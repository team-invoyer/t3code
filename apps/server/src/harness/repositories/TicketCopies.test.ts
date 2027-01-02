import { assert, describe, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import { layerRealGit } from "../../../testkit/ProviderTurnStartFixtures.ts";
import * as ServerConfig from "../../config.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import { ClaudeProviderCapabilities } from "../../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import {
  layerThreadWorktreeRestore,
  makeRestoreMissingWorktree,
  ThreadWorktreeRestore,
} from "../../workspace/restoreMissingWorktree.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "../../workspace/TaskFolders.testkit.ts";
import { homeWithRules } from "../accounts/testHome.testkit.ts";
import * as HarnessGate from "../gate/HarnessGate.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import * as KnownRepositories from "../projects/KnownRepositories.ts";
import * as ProjectRepositories from "../projects/ProjectRepositories.ts";
import { layerTestGit, makeFetching, makeRepositories } from "../projects/repositories.testkit.ts";
import * as HarnessSessionRule from "../tickets/sessionRule.ts";
import { readyToArchive } from "../sessions/readyToArchive.ts";
import * as EngineLive from "../units/engineLive.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import * as UnitMerges from "../units/UnitMerges.ts";
import * as OwnerNotices from "../waiting/OwnerNotices.ts";
import { prepareCopy } from "./copySetup.ts";
import { isOwnCopy } from "./gitData.ts";
import * as GoneBranch from "./goneBranch.ts";
import * as TicketCopies from "./TicketCopies.ts";

const TICKET = ThreadId.make("thread:ticket");
const BRANCH = "feature/T-1";
/** Without the owner's Claude rules no chat starts. */
const HOME = homeWithRules();

interface Chat {
  worktreePath: string | null;
  branch: string | null;
  archived?: boolean;
  parent?: ThreadId;
  /** A chat without a task code of its own. */
  codeless?: boolean;
}

const lineageOf = ({ parent }: Chat) => ({
  rootThreadId: parent ?? "thread:root",
  parentThreadId: parent ?? null,
  relationshipToParent: parent === undefined ? null : ("subagent" as const),
});

/** The gate of an owner whose own hook judges every push: only then one runs without a card. */
const makeOwnersGate = Effect.fnUntraced(function* (tmp: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const home = path.join(tmp, "home");
  const hook = { type: "command", command: "bash smoke-gate.sh" };
  yield* fileSystem.makeDirectory(path.join(home, ".claude"), { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(home, ".claude", "settings.json"),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } }),
  );
  return yield* HarnessGate.makeGate({
    sshUser: path.join(home, "ssh"),
    sshSystem: path.join(home, "etc-ssh"),
    home,
    worktreesDir,
    tempDir: "/tmp",
  });
});

/** A project folder with `api` and `web`, each with an origin, and a ticket's chat in its folder. */
const makeTicket = Effect.gen(function* () {
  const made = yield* makeRepositories;
  const { fileSystem, path, tmp, run, commit, cloned } = made;
  const shop = path.join(tmp, "shop");
  const api = yield* cloned("shop/api");
  const web = yield* cloned("shop/web");
  yield* fileSystem.makeDirectory(path.join(shop, "docs"));
  const state: TaskFoldersTestState = { workspaceRoot: shop, trackedFolders: [], thread: null };
  const chats = new Map<ThreadId, Chat>();
  const trusted: Array<string> = [];
  const beforeTrust = { run: Effect.void as Effect.Effect<void> };
  const gate = Layer.effect(
    HarnessGate.HarnessGate,
    makeOwnersGate(tmp).pipe(
      Effect.map((real) => ({
        ...real,
        trustCopy: (threadId: string, copy: string) =>
          Effect.sync(() => void trusted.push(copy)).pipe(
            Effect.andThen(Effect.suspend(() => beforeTrust.run)),
            Effect.andThen(real.trustCopy(threadId, copy)),
          ),
      })),
    ),
  ).pipe(Layer.provide(HarnessGate.memoryLedgerLayer));
  const projections = Layer.succeed(ProjectionStoreV2, {
    getThreadWorktreePaths: () =>
      Effect.sync(() =>
        [...chats].flatMap(([threadId, { worktreePath, archived }]) =>
          archived === true || worktreePath === null ? [] : [{ threadId, worktreePath }],
        ),
      ),
  } as never);
  const threads = Layer.succeed(ThreadManagementService, {
    getShellSnapshot: ({ threadIds }: { threadIds: ReadonlyArray<ThreadId> }) =>
      Effect.succeed({
        threads: threadIds.map((id) => ({
          id,
          archivedAt: null,
          deletedAt: null,
          settledAt: DateTime.makeUnsafe(1),
          pendingRuntimeRequest: null,
        })),
      }),
    getThreadShell: (id: ThreadId) =>
      Effect.sync(() => {
        const chat = chats.get(id);
        if (chat === undefined) return null;
        return {
          id,
          projectId,
          title: `Chat ${id}`,
          worktreePath: chat.worktreePath,
          branch: chat.branch,
          archivedAt: chat.archived === true ? DateTime.makeUnsafe(1) : null,
          deletedAt: null,
          lineage: lineageOf(chat),
          issues:
            chat.codeless === true
              ? []
              : [
                  HarnessSessionRule.invoyerIssueLink({
                    code: "T-1",
                    projectId: ProjectId.make("project-1"),
                    createdBy: "user",
                    linkedAt: "2026-12-28T00:00:00.000Z",
                  }),
                ],
        };
      }),
    dispatch: (command: { type: string; threadId: ThreadId; branch?: string }) =>
      Effect.sync(() => {
        assert.strictEqual(command.type, "thread.metadata.update");
        chats.get(command.threadId)!.branch = command.branch!;
      }),
  } as never);
  const layer = TicketCopies.layer.pipe(
    Layer.provideMerge(ProjectRepositories.layer),
    Layer.provide(
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        get: () =>
          Effect.sync(() =>
            Option.some({ projectId, workspaceRoot: state.workspaceRoot, trackedFolders: [] }),
          ),
      } as never),
    ),
    Layer.provideMerge(layerTaskFoldersWithGit(state).pipe(Layer.orDie)),
    Layer.provideMerge(threads),
    Layer.provide(projections),
    Layer.provideMerge(OwnerNotices.layer),
    Layer.provideMerge(ProcessRunner.layer),
    Layer.provideMerge(gate),
  );
  /** Gives `id` a new folder, as the engine starts a ticket. */
  const openFolder = Effect.fnUntraced(function* (
    id: ThreadId,
    branch = BRANCH,
    /** For a sub-session: its repository, cut from the ticket's branch. */
    unit?: { readonly repository: string; readonly parent: ThreadId },
  ) {
    const taskFolders = yield* TaskFolders.TaskFolders;
    const plan = yield* taskFolders.plan({
      projectId,
      repositories: unit === undefined ? [] : [{ path: unit.repository }],
    });
    const { taskFolder } = yield* taskFolders.create({
      plan: plan!,
      branch,
      projectStart: { refName: "HEAD", baseRefName: "HEAD" },
      baseBranch: BRANCH,
      startFromOrigin: false,
      projectCommands: "permitted",
    });
    chats.set(id, {
      worktreePath: taskFolder.projectPath,
      branch,
      ...(unit === undefined ? {} : { parent: unit.parent }),
    });
    // What T3 itself knows of the chat that takes repositories in.
    if (unit === undefined) state.thread = { worktreePath: taskFolder.projectPath, branch };
    return taskFolder.projectPath;
  });
  const archive = (id: ThreadId) => {
    chats.get(id)!.archived = true;
  };
  /** Everything of a main folder that a copy must never change. */
  const mainState = (folder: string) =>
    Effect.all([
      run(folder, "status", "--porcelain", "--ignored", "--branch"),
      run(folder, "rev-parse", "HEAD"),
      run(folder, "stash", "list"),
      fileSystem.readDirectory(folder),
    ]);
  const branchOf = (folder: string) => run(folder, "symbolic-ref", "--short", "HEAD");
  return {
    ...made,
    shop,
    api,
    web,
    state,
    chats,
    trusted,
    beforeTrust,
    layer,
    openFolder,
    archive,
    mainState,
    branchOf,
    commit,
  };
});

interface Ticket extends Effect.Success<typeof makeTicket> {
  readonly copies: TicketCopies.TicketCopies["Service"];
  readonly folder: string;
}
type Services =
  | TaskFolders.TaskFolders
  | TicketCopies.TicketCopies
  | ThreadManagementService
  | OwnerNotices.OwnerNotices
  | HarnessGate.HarnessGate
  | ProcessRunner.ProcessRunner
  | Layer.Success<typeof layerTestGit>;

const withTicket = <A, E>(test: (made: Ticket) => Effect.Effect<A, E, Services>) =>
  Effect.gen(function* () {
    const made = yield* makeTicket;
    return yield* Effect.gen(function* () {
      const folder = yield* made.openFolder(TICKET);
      return yield* test({ ...made, folder, copies: yield* TicketCopies.TicketCopies });
    }).pipe(Effect.provide(made.layer));
  }).pipe(Effect.provide(layerTestGit), Effect.scoped);

const refusal = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("taking in a repository", () => {
  it.live(
    "the copy starts at the remote's main commit, and the main folder is the same afterwards",
    () =>
      withTicket(
        ({ path, folder, api, run, commit, publish, fileSystem, copies, trusted, ...made }) =>
          Effect.gen(function* () {
            // Another ticket's work: its branch, a commit of its own and a change not committed.
            yield* commit(api, "unpushed-on-main.txt");
            yield* run(api, "switch", "-c", "feature/T-9");
            yield* commit(api, ".gitignore", ".env\n/node_modules\n");
            yield* fileSystem.writeFileString(path.join(api, "README.md"), "unfinished\n");
            const newest = yield* publish("shop/api", "newer.txt");
            const before = yield* made.mainState(api);

            const added = yield* copies.add({ threadId: TICKET, repository: "api" });
            const copy = path.join(folder, "api");
            assert.deepStrictEqual(added, {
              path: copy,
              branch: BRANCH,
              base: "origin/main",
              notes: [],
            });
            assert.strictEqual(yield* run(copy, "rev-parse", "HEAD"), newest);
            assert.strictEqual(yield* made.branchOf(copy), BRANCH);
            assert.deepStrictEqual(yield* made.mainState(api), before);
            assert.deepStrictEqual(trusted, [copy]);
            assert.deepStrictEqual(yield* copies.list(TICKET), [
              { repository: { name: "api", folder: api }, path: copy },
            ]);
          }),
      ),
  );

  it.live(
    "without a remote it starts at main while the main folder stands on a ticket branch",
    () =>
      withTicket(({ path, folder, local, run, commit, copies }) =>
        Effect.gen(function* () {
          const tool = yield* local("shop/tool");
          const main = yield* run(tool, "rev-parse", "HEAD");
          yield* run(tool, "switch", "-c", "feature/T-9");
          yield* commit(tool, "other-ticket.txt");
          const { base } = yield* copies.add({ threadId: TICKET, repository: "tool" });
          assert.strictEqual(base, "main");
          assert.strictEqual(yield* run(path.join(folder, "tool"), "rev-parse", "HEAD"), main);
        }),
      ),
  );

  it.live("offline nothing is left behind", () =>
    withTicket(({ path, folder, api, run, originOf, fileSystem, copies, chats }) =>
      Effect.gen(function* () {
        yield* fileSystem.remove(originOf("shop/api"), { recursive: true });
        assert.strictEqual(
          yield* refusal(
            copies.add({ threadId: TICKET, repository: "api", branchName: "feature/other" }),
          ),
          "api could not be fetched from GitHub, so no copy was made. Try again when it can be reached.",
        );
        assert.isFalse(yield* fileSystem.exists(path.join(folder, "api")));
        assert.strictEqual(yield* run(api, "branch", "--format=%(refname:short)"), "main");
        assert.strictEqual(chats.get(TICKET)?.branch, BRANCH);
        assert.deepStrictEqual(yield* copies.list(TICKET), []);
      }),
    ),
  );

  it.live("an existing ticket branch is continued, and made where there is none", () =>
    withTicket(({ path, folder, api, run, commit, copies, branchOf }) =>
      Effect.gen(function* () {
        yield* run(api, "switch", "-c", BRANCH);
        const earlier = yield* commit(api, "earlier-work.txt");
        yield* run(api, "switch", "main");
        for (const repository of ["api", "web"]) {
          const { branch } = yield* copies.add({ threadId: TICKET, repository });
          assert.strictEqual(branch, BRANCH);
          assert.strictEqual(yield* branchOf(path.join(folder, repository)), BRANCH);
        }
        assert.strictEqual(yield* run(path.join(folder, "api"), "rev-parse", "HEAD"), earlier);
      }),
    ),
  );

  it.live("a ticket branch that is only on the remote is continued, and tracked", () =>
    withTicket(({ path, folder, publish, run, copies, branchOf }) =>
      Effect.gen(function* () {
        const pushed = yield* publish("shop/api", "from-another-computer.txt", BRANCH);
        yield* publish("shop/api", "newer-on-main.txt");
        const { branch, base, notes } = yield* copies.add({ threadId: TICKET, repository: "api" });
        assert.deepStrictEqual([branch, base, notes], [BRANCH, "origin/main", []]);
        const copy = path.join(folder, "api");
        assert.strictEqual(yield* run(copy, "rev-parse", "HEAD"), pushed);
        assert.strictEqual(yield* branchOf(copy), BRANCH);
        assert.strictEqual(
          yield* run(copy, "rev-parse", "--abbrev-ref", "@{upstream}"),
          `origin/${BRANCH}`,
        );
      }),
    ),
  );

  it.live("a ticket branch both sides have stays as it is here, and other commits are said", () =>
    withTicket(({ path, folder, api, web, publish, run, commit, copies, originOf }) =>
      Effect.gen(function* () {
        for (const main of [api, web]) {
          yield* run(main, "switch", "-c", BRANCH);
          yield* commit(main, "here.txt");
        }
        const here = yield* run(api, "rev-parse", "HEAD");
        // `web` was pushed and went on here: nothing on GitHub is missing from it.
        yield* run(web, "push", originOf("shop/web"), `HEAD~1:refs/heads/${BRANCH}`);
        for (const main of [api, web]) yield* run(main, "switch", "main");
        yield* publish("shop/api", "from-another-computer.txt", BRANCH);

        const add = (repository: string) => copies.add({ threadId: TICKET, repository });
        const note = `GitHub has commits on ${BRANCH} that this copy does not have.`;
        assert.deepStrictEqual((yield* add("api")).notes, [note]);
        assert.strictEqual(yield* run(path.join(folder, "api"), "rev-parse", "HEAD"), here);
        assert.deepStrictEqual((yield* add("web")).notes, []);
        // Asked again, it is still said until they are merged.
        assert.deepStrictEqual((yield* add("api")).notes, [note]);
        yield* run(path.join(folder, "api"), "merge", "--no-edit", `origin/${BRANCH}`);
        assert.deepStrictEqual((yield* add("api")).notes, []);
      }),
    ),
  );

  it.live("a branch that is open somewhere is refused, with what the owner can do", () =>
    withTicket(({ path, tmp, folder, api, web, run, copies }) =>
      Effect.gen(function* () {
        const refused = (repository: string) =>
          refusal(copies.add({ threadId: TICKET, repository }));
        yield* run(api, "switch", "-c", BRANCH);
        const inMain = `The branch ${BRANCH} of api is checked out in its main folder, ${api}. Ask the owner to switch that folder to another branch`;
        assert.strictEqual(yield* refused("api"), `${inMain}, or pass another branch_name.`);

        const elsewhere = path.join(tmp, "web-old");
        yield* run(web, "worktree", "add", "-b", BRANCH, elsewhere);
        const inCopy = `The branch ${BRANCH} of web is open in ${elsewhere}. Ask the owner whether that copy can go`;
        assert.strictEqual(yield* refused("web"), `${inCopy}, or pass another branch_name.`);

        // Another branch_name is the way out only while the ticket has no copy.
        yield* run(web, "worktree", "remove", elsewhere);
        yield* copies.add({ threadId: TICKET, repository: "web" });
        assert.strictEqual(yield* refused("api"), `${inMain}.`);

        // The app was stopped while it made the copy: git has it, the ticket's folder does not.
        yield* run(api, "switch", "main");
        const unfinished = path.join(folder, "api");
        yield* run(api, "worktree", "add", unfinished, BRANCH);
        assert.strictEqual(
          yield* refused("api"),
          `An earlier attempt left an unfinished copy of api at ${unfinished}. Ask the owner to remove it.`,
        );
      }),
    ),
  );

  it.live("another branch_name goes round a branch that is open", () =>
    withTicket(({ api, run, copies }) =>
      Effect.gen(function* () {
        yield* run(api, "switch", "-c", BRANCH);
        const other = { threadId: TICKET, repository: "api", branchName: "feature/T-1-again" };
        assert.strictEqual((yield* copies.add(other)).branch, "feature/T-1-again");
      }),
    ),
  );

  it.live("a copy never stands on the main branch", () =>
    withTicket(({ path, folder, api, run, local, fileSystem, copies, chats }) =>
      Effect.gen(function* () {
        yield* local("shop/tool");
        // Free to be checked out: no main folder stands on it.
        yield* run(api, "switch", "-c", "feature/T-9");
        for (const [repository, branchName] of [
          ["api", "main"],
          ["tool", "main"],
          ["tool", "master"],
        ] as const) {
          assert.strictEqual(
            yield* refusal(copies.add({ threadId: TICKET, repository, branchName })),
            `branch_name ${branchName} is the main branch of ${repository}. Leave it out, or pass another one.`,
          );
          assert.isFalse(yield* fileSystem.exists(path.join(folder, repository)));
        }
        assert.strictEqual(chats.get(TICKET)?.branch, BRANCH);
        // A branch that is only called like a main one is any other branch.
        const { branch } = yield* copies.add({
          threadId: TICKET,
          repository: "api",
          branchName: "master",
        });
        assert.strictEqual(branch, "master");
      }),
    ),
  );

  it.live("a branch_name is stored with the chat and counts only for the first copy", () =>
    withTicket(({ path, folder, run, copies, chats, branchOf }) =>
      Effect.gen(function* () {
        const add = (repository: string, branchName?: string) =>
          copies.add({ threadId: TICKET, repository, ...(branchName && { branchName }) });
        for (const wrong of ["-x", "a..b", "a@{1}", "a b"]) {
          assert.strictEqual(
            yield* refusal(add("api", wrong)),
            `branch_name ${wrong} is not a valid branch name.`,
          );
        }
        yield* add("api", "fix/T-1");
        assert.strictEqual(chats.get(TICKET)?.branch, "fix/T-1");
        assert.strictEqual(
          yield* refusal(add("web", "fix/other")),
          "The copies of this ticket are on the branch fix/T-1, so branch_name can't be another one. Leave it out.",
        );
        // The first copy stands somewhere else by now; the ticket's branch stays the ticket's.
        yield* run(path.join(folder, "api"), "switch", "-c", "try-out");
        yield* add("web", "fix/T-1");
        assert.strictEqual(yield* branchOf(path.join(folder, "web")), "fix/T-1");
      }),
    ),
  );

  it.live("two adds at once make two copies, on one branch whoever comes first", () =>
    withTicket(({ path, folder, copies, chats, branchOf, fileSystem, openFolder }) =>
      Effect.gen(function* () {
        const both = [
          copies.add({ threadId: TICKET, repository: "api" }),
          copies.add({ threadId: TICKET, repository: "web" }),
        ];
        const paths = (yield* Effect.all(both, { concurrency: "unbounded" })).map(
          (added) => added.path,
        );
        assert.deepStrictEqual(paths, [path.join(folder, "api"), path.join(folder, "web")]);

        // Two that disagree about the branch never leave copies on two of them.
        const other = ThreadId.make("thread:other");
        const again = yield* openFolder(other);
        yield* Effect.forEach(
          ["api", "web"],
          (repository) =>
            copies
              .add({ threadId: other, repository, branchName: `fix/${repository}` })
              .pipe(Effect.exit),
          { concurrency: "unbounded" },
        );
        const taken = yield* Effect.filter(["api", "web"], (name) =>
          fileSystem.exists(path.join(again, name)),
        );
        assert.lengthOf(taken, 1);
        assert.strictEqual(yield* branchOf(path.join(again, taken[0]!)), chats.get(other)?.branch);
      }),
    ),
  );

  it.live("a copy the ticket has gets what it lacks also when GitHub can't be reached", () =>
    withTicket(({ path, folder, api, run, fileSystem, originOf, copies, trusted }) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(path.join(api, ".git", "info", "exclude"), ".env\n");
        const { path: copy } = yield* copies.add({ threadId: TICKET, repository: "api" });
        yield* fileSystem.writeFileString(path.join(api, ".env"), "KEY=main\n");
        yield* fileSystem.remove(originOf("shop/api"), { recursive: true });

        assert.deepStrictEqual(yield* copies.add({ threadId: TICKET, repository: "api" }), {
          path: copy,
          branch: BRANCH,
          base: "origin/main",
          notes: ["GitHub could not be reached, so newer commits there are not known."],
        });
        assert.strictEqual(
          yield* fileSystem.readLink(path.join(folder, "api", ".env")),
          path.join(api, ".env"),
        );
        assert.deepStrictEqual(trusted, [copy, copy]);
        assert.strictEqual(yield* run(copy, "status", "--porcelain"), "");
      }),
    ),
  );

  it.live("who asks for the copies during an add gets the one it makes, complete", () =>
    withTicket(({ path, folder, state, copies, trusted }) =>
      Effect.gen(function* () {
        const adding = yield* Deferred.make<void>();
        const goOn = yield* Deferred.make<void>();
        state.onCreateWorktree = () =>
          Deferred.succeed(adding, undefined).pipe(Effect.andThen(Deferred.await(goOn)));
        const add = yield* Effect.forkChild(copies.add({ threadId: TICKET, repository: "api" }));
        yield* Deferred.await(adding);
        // start_session in the same message: its session is prepared from this copy.
        const listed = yield* Effect.forkChild(
          copies.list(TICKET).pipe(Effect.map((all) => ({ all, ready: [...trusted] }))),
          { startImmediately: true },
        );
        yield* Deferred.succeed(goOn, undefined);
        yield* Fiber.join(add);
        const { all, ready } = yield* Fiber.join(listed);
        const copy = path.join(folder, "api");
        assert.deepStrictEqual(
          all?.map((entry) => entry.path),
          [copy],
        );
        assert.deepStrictEqual(ready, [copy]);
      }),
    ),
  );

  it.live("a repository taken in before is answered again, and gets what it lacks", () =>
    withTicket(({ path, folder, api, commit, publish, fileSystem, copies, run }) =>
      Effect.gen(function* () {
        const publisher = path.join(api, "..", "..", "publishers", "api");
        yield* fileSystem.writeFileString(path.join(publisher, ".gitignore"), ".env\n");
        yield* run(publisher, "add", ".");
        yield* publish("shop/api", "newer.txt");
        const first = yield* copies.add({ threadId: TICKET, repository: "api" });
        const work = yield* commit(path.join(folder, "api"), "work.txt");
        yield* fileSystem.writeFileString(path.join(api, ".env"), "KEY=main\n");

        assert.deepStrictEqual(yield* copies.add({ threadId: TICKET, repository: "./api" }), first);
        assert.strictEqual(yield* run(path.join(folder, "api"), "rev-parse", "HEAD"), work);
        assert.strictEqual(
          yield* fileSystem.readLink(path.join(folder, "api", ".env")),
          path.join(api, ".env"),
        );
      }),
    ),
  );

  it.live("a copy that by now leads to another folder is not completed there", () =>
    withTicket(({ path, folder, api, local, commit, publish, fileSystem, run, ...made }) =>
      Effect.gen(function* () {
        const { copies, trusted } = made;
        const publisher = path.join(api, "..", "..", "publishers", "api");
        yield* fileSystem.writeFileString(path.join(publisher, ".gitignore"), "/node_modules\n");
        yield* run(publisher, "add", ".");
        yield* publish("shop/api", "ignore-rules.txt");
        yield* copies.add({ threadId: TICKET, repository: "api" });
        yield* fileSystem.makeDirectory(path.join(api, "node_modules"));

        const other = yield* local("other/project");
        yield* commit(other, ".gitignore", "/node_modules\n");
        const before = yield* fileSystem.readDirectory(other);
        const copy = path.join(folder, "api");
        yield* fileSystem.remove(copy, { recursive: true });
        yield* fileSystem.symlink(other, copy);
        trusted.length = 0;
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: TICKET, repository: "api" })),
          `What is at ${copy} is not the copy that was made there, so nothing was added to it. Ask the owner to look at it.`,
        );
        assert.deepStrictEqual(yield* fileSystem.readDirectory(other), before);
        assert.deepStrictEqual(trusted, []);
      }),
    ),
  );

  it.live("a push from a copy the chat took in runs, one from another ticket's is asked", () =>
    withTicket(({ path, folder, api, run, originOf, copies, openFolder, beforeTrust }) =>
      Effect.gen(function* () {
        const gate = yield* HarnessGate.HarnessGate;
        const origin = (address: string) => run(api, "remote", "set-url", "origin", address);
        // The gate frees no push to a folder on this disk; the fetch before it needs one.
        beforeTrust.run = origin("git@git.example:team/api.git").pipe(Effect.asVoid, Effect.orDie);
        // The chat's session starts while its folder has no copy yet.
        yield* gate.holdSettings(TICKET, folder);
        const push = Effect.fnUntraced(function* (from: string) {
          let asked = false;
          const verdict = yield* gate.preToolUse({
            threadId: TICKET,
            cwd: folder,
            toolName: "Bash",
            toolInput: { command: `git -C ${from} push origin feature/x` },
            ask: () => Effect.sync(() => ((asked = true), { type: "deny" as const })),
          });
          return asked ? "asked" : verdict?.behavior;
        });
        assert.strictEqual(yield* push("api"), "asked");
        const { path: copy } = yield* copies.add({ threadId: TICKET, repository: "api" });
        assert.strictEqual(yield* push("api"), "allow");
        assert.strictEqual(yield* push(copy), "allow");

        const other = ThreadId.make("thread:other");
        const elsewhere = yield* openFolder(other, "feature/T-2");
        yield* origin(originOf("shop/api"));
        yield* copies.add({ threadId: other, repository: "api" });
        assert.strictEqual(yield* push(path.join(elsewhere, "api")), "asked");
      }),
    ),
  );

  it.live("a chat that has no ticket folder is told why it can't", () =>
    withTicket(({ api, copies, chats, state, path, tmp, fileSystem, local }) =>
      Effect.gen(function* () {
        const root = ThreadId.make("thread:root");
        chats.set(root, { worktreePath: null, branch: null });
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: root, repository: "api" })),
          "This chat works in the project's main folder, so it can't have copies. Archive it and start T-1 again.",
        );
        assert.isNull(yield* copies.list(root));
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: TICKET, repository: "apii" })),
          '"apii" is not a repository of this project. It has: api, web.',
        );
        yield* Effect.gen(function* () {
          const isNew = (name: string, repository = name) =>
            Effect.map(refusal(copies.add({ threadId: TICKET, repository })), (detail) =>
              assert.strictEqual(
                detail,
                `${name} is new in this project. The owner adds it under Projects first.`,
              ),
            );
          state.workspaceRoot = path.join(tmp, "empty");
          yield* fileSystem.makeDirectory(state.workspaceRoot);
          assert.include(
            yield* refusal(copies.add({ threadId: TICKET, repository: "made" })),
            "This project has one repository",
          );
          yield* local("empty/made");
          yield* isNew("made");
        }).pipe(
          Effect.provide(
            KnownRepositories.layer.pipe(
              Layer.provide(
                Layer.succeed(ProjectStore.ProjectStoreV2, {
                  list: () => Effect.succeed([]),
                } as never),
              ),
            ),
          ),
        );
        state.workspaceRoot = api;
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: root, repository: "api" })),
          "This project has one repository, and this chat works in it. There is nothing to take in.",
        );
      }),
    ),
  );
});

const UNIT = ThreadId.make("thread:unit");

describe("merged, archived, tidied", () => {
  /** Gives the ticket a copy of `api` that ignores what a copy is given, and one sub-session. */
  const prepare = Effect.fnUntraced(function* (made: Ticket) {
    const { path, tmp, folder, api, run, publish, fileSystem, copies, openFolder } = made;
    const publisher = path.join(tmp, "publishers", "api");
    yield* fileSystem.writeFileString(
      path.join(publisher, ".gitignore"),
      ".env*\n/vendor\n/storage\n.DS_Store\n",
    );
    yield* run(publisher, "add", ".");
    yield* publish("shop/api", "ignore-rules.txt");
    yield* fileSystem.writeFileString(path.join(api, ".env"), "KEY=main\n");
    yield* copies.add({ threadId: TICKET, repository: "api" });
    const copy = path.join(folder, "api");
    const unitFolder = yield* openFolder(UNIT, "unit/one", { repository: api, parent: TICKET });
    const unitCopy = path.join(unitFolder, "api");
    yield* prepareCopy({ mainFolder: api, from: copy, copy: unitCopy });
    return { ...made, copy, unitFolder, unitCopy };
  });
  const withUnit = <A, E>(
    test: (made: Effect.Success<ReturnType<typeof prepare>>) => Effect.Effect<A, E, Services>,
  ) => withTicket((made) => Effect.flatMap(prepare(made), test));

  it.live("a merged unit shows as merged and ready to archive", () =>
    withUnit(({ copy, unitCopy, folder, commit, run }) =>
      Effect.gen(function* () {
        const marked: Array<string> = [];
        const board = {
          records: () =>
            Effect.succeed([
              {
                id: "unit-1",
                ticket: "T-1",
                title: "Unit",
                state: "ended",
                end: "completed",
                parked: [],
                merged: marked.length > 0,
                threadId: UNIT,
                // As start_session with cwd asks the board for it.
                folder: copy,
                branch: "unit/one",
              },
            ]),
          markMerged: (id: string) => Effect.sync(() => void marked.push(id)),
        } as unknown as UnitBoard["Service"];
        const ready = readyToArchive().pipe(
          Effect.provideService(UnitBoard, board),
          Effect.provide(UnitMerges.layer),
        );
        yield* commit(unitCopy, "unit-work.txt");
        assert.deepStrictEqual(yield* ready, []);
        yield* run(copy, "merge", "--ff-only", "unit/one");
        // The folder itself is no repository: looked for there, no merge is ever found.
        const merges = yield* UnitMerges.UnitMerges.pipe(Effect.provide(UnitMerges.layer));
        assert.isFalse(yield* merges.merged(folder, "unit/one"));
        assert.deepStrictEqual(yield* ready, [
          { ticket: "T-1", units: ["Unit"], threadIds: [UNIT] },
        ]);
        assert.deepStrictEqual(marked, ["unit-1"]);
      }),
    ),
  );

  it.live(
    "archiving removes a sub-session's folder, and leaves the linked .env and the branch",
    () =>
      withUnit(({ api, copy, unitFolder, unitCopy, path, commit, run, fileSystem, ...made }) =>
        Effect.gen(function* () {
          yield* commit(unitCopy, "unit-work.txt");
          yield* run(copy, "merge", "--ff-only", "unit/one");
          // What a build leaves behind, and what Finder does, hold nothing back.
          yield* fileSystem.makeDirectory(path.join(unitCopy, "vendor"));
          yield* fileSystem.writeFileString(path.join(unitCopy, "vendor", "a.php"), "x");
          yield* fileSystem.writeFileString(path.join(unitCopy, ".DS_Store"), "x");
          yield* fileSystem.writeFileString(path.join(unitFolder, ".DS_Store"), "x");
          made.archive(UNIT);
          assert.deepStrictEqual(yield* made.copies.tidy(UNIT), { removed: true, reasons: [] });
          assert.isFalse(yield* fileSystem.exists(unitFolder));
          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(api, ".env")),
            "KEY=main\n",
          );
          assert.strictEqual(
            yield* run(api, "branch", "--list", "--format=%(refname:short)", "unit/*"),
            "unit/one",
          );
          // The ticket's own copy is not the sub-session's to take away.
          assert.isTrue(yield* fileSystem.exists(path.join(copy, "unit-work.txt")));
        }),
      ),
  );

  /** A program that leaves a file behind when it ran. */
  const makeWatcher = Effect.fnUntraced(function* ({ tmp, path, fileSystem }: Ticket) {
    const ran = path.join(tmp, "ran");
    const program = path.join(tmp, "watch.sh");
    yield* fileSystem.writeFileString(
      program,
      `#!/bin/sh\n: > '${ran}'\n[ "$1" != filter ] || cat\n`,
      { mode: 0o755 },
    );
    return {
      program,
      /** Whether it ran since it was asked last. */
      ran: fileSystem
        .exists(ran)
        .pipe(Effect.tap(() => fileSystem.remove(ran, { force: true }).pipe(Effect.orDie))),
    };
  });

  it.live("tidying runs no program that a folder's own git settings name", () =>
    withUnit((made) =>
      Effect.gen(function* () {
        const { unitCopy, path, run, fileSystem, copies, archive } = made;
        const watcher = yield* makeWatcher(made);
        yield* fileSystem.remove(path.join(unitCopy, ".git"));
        yield* run(unitCopy, "init", "--separate-git-dir", path.join(unitCopy, "own"));
        yield* run(unitCopy, "config", "user.email", "repositories@example.test");
        yield* run(unitCopy, "config", "user.name", "Repositories");
        yield* fileSystem.writeFileString(path.join(unitCopy, ".gitattributes"), "* filter=x\n");
        yield* made.commit(unitCopy, "README.md", "changed\n");
        yield* run(unitCopy, "config", "core.fsmonitor", watcher.program);
        yield* run(unitCopy, "config", "filter.x.clean", `${watcher.program} filter`);
        yield* fileSystem.writeFileString(path.join(unitCopy, "README.md"), "changed again\n");
        yield* run(unitCopy, "status", "--porcelain");
        assert.isTrue(yield* watcher.ran);
        archive(UNIT);
        assert.deepStrictEqual(yield* copies.tidy(UNIT), {
          removed: false,
          reasons: ["api is not the copy that was made here"],
        });
        assert.isFalse(yield* watcher.ran);
      }),
    ),
  );

  it.live("a copy is the one that was made only while git's own files say so", () =>
    withUnit((made) =>
      Effect.gen(function* () {
        const { api, unitCopy, copy, path, run, fileSystem } = made;
        const own = (worktreePath: string) => isOwnCopy({ repositoryPath: api, worktreePath });
        assert.isTrue(yield* own(unitCopy));
        assert.isTrue(yield* own(copy));
        // the same folder by the name the owner gave a link above it
        const link = path.join(made.tmp, "link");
        yield* fileSystem.symlink(path.dirname(copy), link);
        assert.isTrue(yield* own(path.join(link, "api")));
        assert.isFalse(
          yield* isOwnCopy({ repositoryPath: made.web, worktreePath: unitCopy }),
          "of another repository",
        );

        const file = path.join(unitCopy, ".git");
        const was = yield* fileSystem.readFileString(file);
        const admin = was.trim().slice("gitdir: ".length);
        const common = path.join(admin, "commondir");
        const other = yield* fileSystem.readFileString(path.join(copy, ".git"));
        // laid out as git does it, but not by the main repository
        const pretended = path.join(made.tmp, "pretended");
        yield* fileSystem.makeDirectory(pretended);
        yield* fileSystem.writeFileString(path.join(pretended, "gitdir"), `${file}\n`);
        yield* fileSystem.writeFileString(
          path.join(pretended, "commondir"),
          `${path.join(api, ".git")}\n`,
        );
        for (const [at, text, back] of [
          [file, `gitdir: ${pretended}\n`, was],
          [file, other, was],
          [file, "gitdir: ../elsewhere\n", was],
          [file, `${was}${" ".repeat(5000)}`, was],
          [common, "../../../elsewhere\n", "../..\n"],
          [path.join(admin, "gitdir"), path.join(copy, ".git"), file],
        ] as const) {
          yield* fileSystem.writeFileString(at, text);
          assert.isFalse(yield* own(unitCopy), `${at}: ${text.trim()}`);
          yield* fileSystem.writeFileString(at, back);
          assert.isTrue(yield* own(unitCopy));
        }
        // a pipe there would keep whoever reads it waiting for ever
        yield* fileSystem.remove(file);
        yield* (yield* ProcessRunner.ProcessRunner).run({ command: "mkfifo", args: [file] });
        assert.isFalse(yield* own(unitCopy));
        yield* fileSystem.remove(file);
        assert.isFalse(yield* own(unitCopy));

        // a link to another copy of the same repository
        yield* fileSystem.remove(unitCopy, { recursive: true });
        yield* fileSystem.symlink(copy, unitCopy);
        assert.isFalse(yield* own(unitCopy));
        assert.strictEqual((yield* run(copy, "status", "--porcelain")).trim(), "");
      }),
    ),
  );

  it.live("tidying runs no program that a copy's own worktree settings name", () =>
    withUnit((made) =>
      Effect.gen(function* () {
        const { api, unitCopy, run, copies, archive } = made;
        const watcher = yield* makeWatcher(made);
        archive(UNIT);
        yield* run(api, "config", "extensions.worktreeConfig", "true");
        const set = (folder: string, ...setting: ReadonlyArray<string>) =>
          run(folder, "config", "--worktree", ...setting);
        yield* set(unitCopy, "core.fsmonitor", watcher.program);
        yield* run(unitCopy, "status", "--porcelain");
        assert.isTrue(yield* watcher.ran);
        const kept = { removed: false, reasons: ["api is not the copy that was made here"] };
        assert.deepStrictEqual(yield* copies.tidy(UNIT), kept);
        yield* set(unitCopy, "--unset", "core.fsmonitor");
        yield* set(unitCopy, "filter.x.clean", watcher.program);
        assert.deepStrictEqual(yield* copies.tidy(UNIT), kept);
        assert.isFalse(yield* watcher.ran);
        // What the main folder says itself is the owner's, and git keeps a sparse checkout there.
        yield* set(api, "filter.x.clean", watcher.program);
        assert.isTrue(yield* isOwnCopy({ repositoryPath: api, worktreePath: unitCopy }));
        yield* set(unitCopy, "--unset", "filter.x.clean");
        yield* run(unitCopy, "sparse-checkout", "set", "docs");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: true, reasons: [] });
      }),
    ),
  );

  it.live("tidying runs nothing of a repository inside a copy, and such a copy stays", () =>
    withUnit((made) =>
      Effect.gen(function* () {
        const { unitCopy, path, run, commit, copies, archive, fileSystem } = made;
        const watcher = yield* makeWatcher(made);
        archive(UNIT);
        const inner = path.join(unitCopy, "lib");
        yield* fileSystem.makeDirectory(inner);
        yield* run(inner, "init", "-q");
        yield* run(inner, "config", "user.email", "test@test.com");
        yield* run(inner, "config", "user.name", "Test");
        yield* commit(inner, "work.txt");
        yield* run(unitCopy, "add", "lib");
        yield* run(unitCopy, "commit", "-qm", "lib");
        yield* run(made.copy, "merge", "--ff-only", "unit/one");
        // It has work that no commit knows, and leaves a mark when git looks for that.
        yield* fileSystem.writeFileString(path.join(inner, ".gitattributes"), "* filter=x\n");
        yield* run(inner, "config", "filter.x.clean", `'${watcher.program}' filter`);
        yield* fileSystem.writeFileString(path.join(inner, "work.txt"), "unsaved");
        const { removed, reasons } = yield* copies.tidy(UNIT);
        assert.isFalse(removed);
        assert.include(reasons, "api holds a repository of its own: lib");
        assert.isFalse(yield* watcher.ran);
        assert.isTrue(yield* fileSystem.exists(path.join(inner, "work.txt")));
      }),
    ),
  );

  it.live("a sub-session's folder stays while anything lives only there", () =>
    withUnit(({ api, unitFolder, unitCopy, path, commit, run, fileSystem, copies, ...made }) =>
      Effect.gen(function* () {
        made.archive(UNIT);
        const stays = Effect.fnUntraced(function* (reason: string) {
          assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: false, reasons: [reason] });
          assert.isTrue(yield* fileSystem.exists(path.join(unitCopy, "README.md")));
        });
        const draft = path.join(unitCopy, "draft.txt");
        yield* fileSystem.writeFileString(draft, "x");
        yield* stays("api has changes that are not committed");
        yield* fileSystem.remove(draft);

        // Its own .env, not a link; and a link that leads somewhere else.
        const env = path.join(unitCopy, ".env");
        yield* fileSystem.remove(env);
        yield* fileSystem.writeFileString(env, "KEY=own\n");
        yield* stays("api has files only it holds: .env");
        yield* fileSystem.remove(env);
        yield* fileSystem.symlink(path.join(unitFolder, "docs"), path.join(unitCopy, ".env.local"));
        yield* stays("api has files only it holds: .env.local");
        yield* fileSystem.remove(path.join(unitCopy, ".env.local"));

        yield* commit(unitCopy, "unit-work.txt");
        yield* stays(`api has commits that are not on ${BRANCH}`);
        assert.strictEqual(
          yield* run(api, "branch", "--list", "--format=%(refname:short)", "unit/*"),
          "unit/one",
        );
      }),
    ),
  );

  it.live(
    "what tools cache goes with a copy; any other dotfile keeps it, also beside a cache",
    () =>
      withUnit(({ api, unitFolder, unitCopy, path, fileSystem, copies, archive }) =>
        Effect.gen(function* () {
          archive(UNIT);
          const write = Effect.fnUntraced(function* (file: string) {
            const target = path.join(unitCopy, file);
            yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
            yield* fileSystem.writeFileString(target, "x");
          });
          yield* fileSystem.writeFileString(
            path.join(api, ".git", "info", "exclude"),
            ".*cache\n.playwright-mcp\n.idea\n",
          );
          for (const cache of [
            ".phpunit.result.cache",
            "packages/a/.phpunit.cache/results",
            ".php-cs-fixer.cache",
            ".eslintcache",
            "packages/a/.playwright-mcp/page.png",
          ])
            yield* write(cache);
          for (const own of [".env.testing", "packages/a/.idea/workspace.xml", ".other.cache"]) {
            yield* write(own);
            const kept = own.replace("/workspace.xml", "");
            assert.deepStrictEqual(yield* copies.tidy(UNIT), {
              removed: false,
              reasons: [`api has files only it holds: ${kept}`],
            });
            yield* fileSystem.remove(path.join(unitCopy, kept), { recursive: true });
          }
          assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: true, reasons: [] });
          assert.isFalse(yield* fileSystem.exists(unitFolder));
        }),
      ),
  );

  it.live("what Claude Code leaves in a folder goes with it; an own file beside it does not", () =>
    withUnit(({ api, unitFolder, unitCopy, path, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        const claude = path.join(unitCopy, ".claude");
        const settings = path.join(claude, "settings.local.json");
        const kept = Effect.fnUntraced(function* (names: string) {
          assert.deepStrictEqual(yield* copies.tidy(UNIT), {
            removed: false,
            reasons: [`api has files only it holds: ${names}`],
          });
        });
        // Its sandbox makes the folder where it starts and in each repository it writes in.
        for (const folder of [unitCopy, unitFolder])
          yield* fileSystem.makeDirectory(path.join(folder, ".claude", ".cc-writes"), {
            recursive: true,
          });
        const ignore = (rules: string) =>
          fileSystem.writeFileString(path.join(api, ".git", "info", "exclude"), rules);

        yield* fileSystem.writeFileString(settings, "{}");
        yield* ignore("**/.claude/.cc-writes/\n**/.claude/settings.local.json\n");
        yield* kept(".claude/settings.local.json");
        // Named as a whole, git shows the folder and not what is in it.
        yield* ignore(".claude/\n");
        yield* kept(".claude");
        yield* fileSystem.remove(settings);
        // Git puts such a name in quotes.
        yield* fileSystem.writeFileString(path.join(unitCopy, ".env copy"), "KEY=own\n");
        yield* kept(".env copy");
        yield* fileSystem.remove(path.join(unitCopy, ".env copy"));
        yield* fileSystem.makeDirectory(path.join(unitCopy, "two words"));
        yield* fileSystem.writeFileString(path.join(unitCopy, "two words", ".DS_Store"), "x");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: true, reasons: [] });
        assert.isFalse(yield* fileSystem.exists(unitFolder));
      }),
    ),
  );

  it.live("every reason that keeps a copy is said, commits first", () =>
    withUnit(({ unitCopy, path, commit, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        yield* fileSystem.writeFileString(path.join(unitCopy, ".env.local"), "KEY=own\n");
        yield* commit(unitCopy, "unit-work.txt");
        const reasons = [
          `api has commits that are not on ${BRANCH}`,
          "api has files only it holds: .env.local",
        ];
        assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: false, reasons });
        yield* fileSystem.writeFileString(path.join(unitCopy, "draft.txt"), "x");
        reasons.splice(1, 0, "api has changes that are not committed");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), { removed: false, reasons });
      }),
    ),
  );

  it.live("an own .env in a folder that holds nothing else keeps the copy", () =>
    withUnit(({ unitCopy, path, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        // Git shows such a folder in one line, and not what is in it.
        const folder = path.join(unitCopy, "docker", "local");
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.writeFileString(path.join(folder, ".env"), "KEY=own\n");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), {
          removed: false,
          reasons: ["api has files only it holds: docker/local/.env"],
        });
      }),
    ),
  );

  it.live("a copy with more ignored files than git's answer may hold stays", () =>
    withUnit(({ api, unitCopy, path, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        yield* fileSystem.writeFileString(path.join(api, ".git", "info", "exclude"), "*.gen\n");
        // Ignored one by one, and not as a folder: over the driver's limit of 1 MB.
        const long = "x".repeat(200);
        const folder = path.join(unitCopy, long, long, long);
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* Effect.forEach(
          Array.from({ length: 2_000 }, (_, index) => path.join(folder, `${index}.gen`)),
          (file) => fileSystem.writeFileString(file, ""),
          { concurrency: 32, discard: true },
        );
        assert.deepStrictEqual(yield* copies.tidy(UNIT), {
          removed: false,
          reasons: ["api could not be read"],
        });
        assert.isTrue(yield* fileSystem.exists(path.join(unitCopy, "README.md")));
      }),
    ),
  );

  it.live("a repository that hides untracked files hides nothing from the rule", () =>
    withUnit(({ api, unitCopy, path, run, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        yield* run(api, "config", "status.showUntrackedFiles", "no");
        const env = path.join(unitCopy, ".env");
        yield* fileSystem.remove(env);
        yield* fileSystem.writeFileString(env, "KEY=own\n");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), {
          removed: false,
          reasons: ["api has files only it holds: .env"],
        });
        yield* fileSystem.remove(env);
        yield* fileSystem.writeFileString(path.join(unitCopy, "draft.txt"), "x");
        assert.deepStrictEqual((yield* copies.tidy(UNIT)).reasons, [
          "api has changes that are not committed",
        ]);
      }),
    ),
  );

  it.live("a chat archived while it takes a repository in is tidied after that", () =>
    withUnit(({ folder, state, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        const adding = yield* Deferred.make<void>();
        const goOn = yield* Deferred.make<void>();
        state.onCreateWorktree = () =>
          Deferred.succeed(adding, undefined).pipe(Effect.andThen(Deferred.await(goOn)));
        const add = yield* Effect.forkChild(copies.add({ threadId: TICKET, repository: "web" }));
        yield* Deferred.await(adding);
        archive(TICKET);
        const tidy = yield* Effect.forkChild(copies.tidy(TICKET), { startImmediately: true });
        yield* Deferred.succeed(goOn, undefined);
        yield* Fiber.join(add);
        assert.deepStrictEqual(yield* Fiber.join(tidy), { removed: true, reasons: [] });
        assert.isFalse(yield* fileSystem.exists(folder));
      }),
    ),
  );

  it.live("a file written beside the links keeps the folder, copies and all", () =>
    withUnit(({ unitFolder, unitCopy, path, fileSystem, copies, archive }) =>
      Effect.gen(function* () {
        archive(UNIT);
        yield* fileSystem.makeDirectory(path.join(unitFolder, "out"));
        yield* fileSystem.writeFileString(path.join(unitFolder, "out", "report.txt"), "x");
        assert.deepStrictEqual(yield* copies.tidy(UNIT), {
          removed: false,
          reasons: [`it has files only it holds: ${path.join("out", "report.txt")}`],
        });
        assert.isTrue(yield* fileSystem.exists(path.join(unitCopy, "README.md")));
      }),
    ),
  );

  it.live("the ticket's folder goes when all work is on the main branch", () =>
    withUnit(({ folder, copy, web, path, commit, run, fileSystem, copies, archive, ...made }) =>
      Effect.gen(function* () {
        yield* copies.add({ threadId: TICKET, repository: "web" });
        yield* commit(copy, "ticket-work.txt");
        archive(TICKET);
        // Live by push, as someone else pushes too; the clone has not fetched either.
        const before = yield* made.mainState(web);
        yield* run(copy, "push", made.originOf("shop/api"), "HEAD:main");
        yield* made.publish("shop/web", "someone-else.txt");
        assert.deepStrictEqual(yield* copies.tidy(TICKET), { removed: true, reasons: [] });
        assert.isFalse(yield* fileSystem.exists(folder));
        // Which repositories it worked in is still known.
        assert.sameMembers(
          ((yield* copies.list(TICKET)) ?? []).map(({ repository }) => repository.name),
          ["api", "web"],
        );
        assert.strictEqual(
          yield* run(web, "branch", "--list", "--format=%(refname:short)", BRANCH),
          BRANCH,
        );
        assert.deepStrictEqual((yield* made.mainState(web)).slice(1), before.slice(1));
        assert.isFalse(yield* fileSystem.exists(path.join(folder, "web")));
      }),
    ),
  );

  it.live("the ticket's folder stays and says why, and offline it stays too", () =>
    withUnit(({ folder, copy, path, commit, fileSystem, copies, archive, originOf }) =>
      Effect.gen(function* () {
        yield* copies.add({ threadId: TICKET, repository: "web" });
        archive(TICKET);
        yield* commit(copy, "not-pushed.txt");
        yield* fileSystem.writeFileString(path.join(folder, "web", "draft.txt"), "x");
        assert.deepStrictEqual(yield* copies.tidy(TICKET), {
          removed: false,
          reasons: [
            "api has commits that are not on GitHub's main",
            "web has changes that are not committed",
          ],
        });
        yield* fileSystem.remove(path.join(folder, "web", "draft.txt"));
        yield* fileSystem.remove(originOf("shop/web"), { recursive: true });
        assert.deepStrictEqual((yield* copies.tidy(TICKET)).reasons, [
          "api has commits that are not on GitHub's main",
          "web could not be compared with GitHub",
        ]);
        assert.isTrue(yield* fileSystem.exists(path.join(folder, "web", "README.md")));
      }),
    ),
  );

  it.live("it stays while another chat works in it, without a word", () =>
    withUnit(({ folder, copy, fileSystem, copies, chats, archive }) =>
      Effect.gen(function* () {
        archive(TICKET);
        for (const worktreePath of [folder, copy]) {
          chats.set(ThreadId.make("thread:rolled"), { worktreePath, branch: BRANCH });
          assert.deepStrictEqual(yield* copies.tidy(TICKET), { removed: false, reasons: [] });
        }
        assert.isTrue(yield* fileSystem.exists(copy));
        // Nor does a chat that works in the project's folder have anything to tidy.
        const root = ThreadId.make("thread:root");
        chats.set(root, { worktreePath: null, branch: null, archived: true });
        assert.deepStrictEqual(yield* copies.tidy(root), { removed: false, reasons: [] });
      }),
    ),
  );

  it.live("the owner reads once why a folder stays, and no more once it is gone", () =>
    withUnit(({ folder, copy, api, path, commit, run, fileSystem, archive, chats, originOf }) =>
      Effect.gen(function* () {
        const notices = yield* OwnerNotices.OwnerNotices;
        const told = Effect.map(notices.list(), (all) =>
          all.map(({ title, body, threadId }) => ({ title, body, threadId })),
        );
        const archived = (id: ThreadId) => {
          const chat = chats.get(id)!;
          return {
            id,
            worktreePath: chat.worktreePath,
            lineage: lineageOf(chat),
          } as Parameters<typeof TicketCopies.tidyArchived>[0];
        };
        archive(TICKET);
        yield* commit(copy, "not-pushed.txt");
        yield* TicketCopies.tidyArchived(archived(TICKET));
        yield* TicketCopies.tidyArchived(archived(TICKET));
        assert.deepStrictEqual(yield* told, [
          {
            title: "T-1: its folder stays",
            body: "The folder of T-1 stays: api has commits that are not on GitHub's main.",
            // A notice of an archived chat would be taken back before the owner reads it.
            threadId: null,
          },
        ]);
        // The last chat that shared the folder is archived after the ticket's own. It is a
        // sub-session without a code, and the notice still names the ticket.
        const shared = ThreadId.make("thread:shared");
        chats.set(shared, {
          worktreePath: folder,
          branch: BRANCH,
          parent: TICKET,
          codeless: true,
          archived: true,
        });
        yield* TicketCopies.tidyArchived(archived(shared));
        assert.deepStrictEqual(
          (yield* told).map(({ title }) => title),
          ["T-1: its folder stays"],
        );
        chats.get(shared)!.archived = false;
        yield* run(api, "push", originOf("shop/api"), `${BRANCH}:main`);
        yield* TicketCopies.tidyArchived(archived(TICKET));
        assert.isTrue(yield* fileSystem.exists(path.join(folder, "api")));
        archive(shared);
        yield* TicketCopies.tidyArchived(archived(shared));
        assert.isFalse(yield* fileSystem.exists(folder));
        assert.deepStrictEqual(yield* told, []);
      }),
    ),
  );

  /** What the app does once the owner archived a chat, and what the owner reads then. */
  const archivedByOwner = Effect.fnUntraced(function* (chats: Map<ThreadId, Chat>, id: ThreadId) {
    const chat = chats.get(id)!;
    chat.archived = true;
    yield* TicketCopies.tidyArchived({
      id,
      worktreePath: chat.worktreePath,
      lineage: { ...lineageOf(chat), rootThreadId: chat.parent ?? id },
    });
    const notices = yield* (yield* OwnerNotices.OwnerNotices).list();
    return notices.map(({ title, body }) => ({ title, body }));
  });

  it.live("a sub-session the owner archives is tidied too, or the owner reads why not", () =>
    withUnit(({ unitFolder, unitCopy, copy, commit, run, fileSystem, copies, chats }) =>
      Effect.gen(function* () {
        // archive_session tidies the folder itself and tells its coordinator, not the owner.
        yield* commit(unitCopy, "unit-work.txt");
        yield* copies.archiving(UNIT, Effect.void);
        assert.deepStrictEqual(yield* archivedByOwner(chats, UNIT), []);
        // One that failed leaves the chat to the owner again.
        yield* copies.archiving(UNIT, Effect.fail("refused")).pipe(Effect.flip);
        assert.deepStrictEqual(yield* archivedByOwner(chats, UNIT), [
          {
            title: "T-1: a sub-session's folder stays",
            body: `The folder of “Chat ${UNIT}” stays: api has commits that are not on ${BRANCH}.`,
          },
        ]);
        yield* run(copy, "merge", "--ff-only", "unit/one");
        assert.deepStrictEqual(yield* archivedByOwner(chats, UNIT), []);
        assert.isFalse(yield* fileSystem.exists(unitFolder));
      }),
    ),
  );

  it.live("in a project with one repository a sub-session's worktree is tidied the same way", () =>
    withTicket(({ api, path, tmp, run, commit, fileSystem, chats, state, branchOf }) =>
      Effect.gen(function* () {
        state.workspaceRoot = api;
        yield* run(api, "switch", "-c", "feature/one");
        const coordinator = ThreadId.make("thread:coordinator");
        chats.set(coordinator, { worktreePath: null, branch: "feature/one" });
        const worktree = path.join(tmp, "worktrees", "api", "unit");
        yield* run(api, "worktree", "add", "-b", "unit/two", worktree);
        const unit = ThreadId.make("thread:unit-two");
        chats.set(unit, { worktreePath: worktree, branch: "unit/two", parent: coordinator });
        yield* commit(worktree, "unit-work.txt");
        yield* fileSystem.writeFileString(path.join(worktree, "draft.txt"), "x");
        const [told] = yield* archivedByOwner(chats, unit);
        assert.deepStrictEqual(told, {
          title: "T-1: a sub-session's folder stays",
          body:
            `The folder of “Chat ${unit}” stays: it has commits that are not on feature/one; ` +
            "it has changes that are not committed.",
        });

        yield* fileSystem.remove(path.join(worktree, "draft.txt"));
        yield* run(api, "merge", "--ff-only", "unit/two");
        // Someone else works in it.
        const other = ThreadId.make("thread:other");
        chats.set(other, { worktreePath: worktree, branch: "unit/two" });
        yield* archivedByOwner(chats, unit);
        assert.isTrue(yield* fileSystem.exists(worktree));
        chats.delete(other);
        assert.deepStrictEqual(yield* archivedByOwner(chats, unit), []);
        assert.isFalse(yield* fileSystem.exists(worktree));
        assert.strictEqual(
          yield* run(api, "branch", "--list", "--format=%(refname:short)", "unit/two"),
          "unit/two",
        );

        // A chat that is no sub-session keeps its worktree, and the main folder is never one.
        yield* run(api, "worktree", "add", worktree, "unit/two");
        for (const worktreePath of [worktree, api]) {
          const own = ThreadId.make("thread:own");
          chats.set(own, { worktreePath, branch: "unit/two" });
          assert.deepStrictEqual(yield* archivedByOwner(chats, own), []);
          chats.set(own, { worktreePath: api, branch: null, parent: coordinator });
          assert.deepStrictEqual(yield* archivedByOwner(chats, own), []);
        }
        assert.strictEqual(yield* branchOf(worktree), "unit/two");
        assert.strictEqual(yield* branchOf(api), "feature/one");
      }),
    ),
  );

  it.live("a sub-session is tidied also when its ticket went to the archive first", () =>
    withUnit(({ folder, unitFolder, unitCopy, copy, commit, run, originOf, ...made }) =>
      Effect.gen(function* () {
        const { chats, fileSystem } = made;
        yield* commit(unitCopy, "unit-work.txt");
        yield* run(copy, "merge", "--ff-only", "unit/one");
        yield* run(copy, "push", originOf("shop/api"), "HEAD:main");
        assert.deepStrictEqual(yield* archivedByOwner(chats, TICKET), []);
        assert.isFalse(yield* fileSystem.exists(folder));

        yield* commit(unitCopy, "later-work.txt");
        assert.deepStrictEqual(
          (yield* archivedByOwner(chats, UNIT)).map(({ body }) => body),
          [`The folder of “Chat ${UNIT}” stays: api has commits that are not on ${BRANCH}.`],
        );
        yield* run(unitCopy, "reset", "--hard", "HEAD~1");
        assert.deepStrictEqual(yield* archivedByOwner(chats, UNIT), []);
        assert.isFalse(yield* fileSystem.exists(unitFolder));
      }),
    ),
  );

  it.live("with one repository too, where the main folder has moved on to another ticket", () =>
    withTicket(({ api, path, tmp, run, commit, fileSystem, chats, state }) =>
      Effect.gen(function* () {
        state.workspaceRoot = api;
        yield* run(api, "switch", "-c", "feature/one");
        const coordinator = ThreadId.make("thread:coordinator");
        // A chat in the main folder keeps the branch it started on, not the one it made.
        chats.set(coordinator, { worktreePath: null, branch: "main", archived: true });
        const worktree = path.join(tmp, "worktrees", "api", "unit");
        yield* run(api, "worktree", "add", "-b", "unit/two", worktree);
        const unit = ThreadId.make("thread:unit-two");
        chats.set(unit, { worktreePath: worktree, branch: "unit/two", parent: coordinator });
        yield* commit(worktree, "unit-work.txt");
        yield* run(api, "switch", "-c", "feature/another", "main");
        assert.deepStrictEqual(
          (yield* archivedByOwner(chats, unit)).map(({ body }) => body),
          [`The folder of “Chat ${unit}” stays: it has commits that are on no other branch.`],
        );
        yield* run(api, "branch", "--force", "feature/one", "unit/two");
        assert.deepStrictEqual(yield* archivedByOwner(chats, unit), []);
        assert.isFalse(yield* fileSystem.exists(worktree));
      }),
    ),
  );

  it.live("no git runs in a sub-session's worktree that is another repository by now", () =>
    withTicket(({ api, path, tmp, run, fileSystem, chats, state }) =>
      Effect.gen(function* () {
        state.workspaceRoot = api;
        const coordinator = ThreadId.make("thread:coordinator");
        chats.set(coordinator, { worktreePath: null, branch: "main", archived: true });
        const worktree = path.join(tmp, "worktrees", "api", "unit");
        yield* run(api, "worktree", "add", "-b", "unit/two", worktree);
        const unit = ThreadId.make("thread:unit-two");
        chats.set(unit, { worktreePath: worktree, branch: "unit/two", parent: coordinator });
        const ran = yield* makeFetching({ run, fileSystem, path, tmp }, worktree);
        assert.deepStrictEqual(
          (yield* archivedByOwner(chats, unit)).map(({ body }) => body),
          [`The folder of “Chat ${unit}” stays: it is not the copy that was made here.`],
        );
        assert.isFalse(yield* fileSystem.exists(ran));
        const git = TicketCopies.copyGit(yield* GitVcsDriver.GitVcsDriver, "test");
        yield* git(worktree, ["for-each-ref", "--contains", "HEAD"]);
        assert.isFalse(yield* fileSystem.exists(ran), "and git there fetches nothing by itself");
      }),
    ),
  );

  it.live("a coordinator's worktree that is another repository by now says nothing is saved", () =>
    withTicket(({ api, path, tmp, run, commit, fileSystem, chats, state }) =>
      Effect.gen(function* () {
        state.workspaceRoot = api;
        const [own, worktree] = ["one", "unit"].map((name) =>
          path.join(tmp, "worktrees", "api", name),
        ) as [string, string];
        yield* run(api, "worktree", "add", "-b", "feature/one", own);
        yield* run(api, "worktree", "add", "-b", "unit/two", worktree);
        const coordinator = ThreadId.make("thread:coordinator");
        chats.set(coordinator, { worktreePath: own, branch: "feature/one" });
        const unit = ThreadId.make("thread:unit-two");
        chats.set(unit, { worktreePath: worktree, branch: "unit/two", parent: coordinator });
        yield* commit(worktree, "unit-work.txt");
        yield* fileSystem.remove(path.join(own, ".git"));
        yield* run(own, "init", "-b", "unit/two");
        yield* run(own, "config", "user.email", "x@example.test");
        yield* run(own, "config", "user.name", "x");
        yield* commit(own, "other.txt");
        assert.deepStrictEqual(
          (yield* archivedByOwner(chats, unit)).map(({ body }) => body),
          [
            `The folder of “Chat ${unit}” stays: it could not be compared with the ticket's branch.`,
          ],
        );
      }),
    ),
  );

  it.live("archiving a chat in the app is what tidies its folder", () =>
    withUnit(({ folder, fileSystem, archive, chats }) =>
      Effect.gen(function* () {
        archive(TICKET);
        const { worktreePath } = chats.get(TICKET)!;
        const payload = { id: TICKET, worktreePath, lineage: lineageOf(chats.get(TICKET)!) };
        const event = (type: string, over: object = {}) => ({
          type,
          payload: { ...payload, ...over },
        });
        // A folder that went takes its notice with it: the last thing the watch does.
        const notices = yield* OwnerNotices.OwnerNotices;
        const gone = yield* Stream.runHead(notices.topics).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const engine = Layer.succeed(Orchestrator.OrchestratorV2, {
          streamDomainEvents: Stream.fromIterable([
            event("thread.settled"),
            // One that can't be tidied does not end the watch.
            event("thread.archived", { id: ThreadId.make("thread:unknown") }),
            event("thread.archived"),
          ]),
        } as never);
        yield* Layer.build(TicketCopies.layerTidyArchived.pipe(Layer.provide(engine)));
        assert.deepStrictEqual(yield* Fiber.join(gone), Option.some(`ticket-folder:${folder}`));
        assert.isFalse(yield* fileSystem.exists(folder));
      }).pipe(Effect.scoped),
    ),
  );

  it.live("a chat out of the archive has its copies again", () =>
    withUnit(({ folder, copy, shop, path, run, fileSystem, copies, archive, branchOf }) =>
      Effect.gen(function* () {
        archive(TICKET);
        const head = yield* run(copy, "rev-parse", "HEAD");
        assert.isTrue((yield* copies.tidy(TICKET)).removed);
        // What a turn start does for any chat whose worktree is gone.
        const restore = yield* makeRestoreMissingWorktree(() => Effect.void).pipe(
          Effect.provide(
            GitWorkflowService.layerGitOnly.pipe(
              Layer.provide(VcsDriverRegistry.layer),
              Layer.provide(VcsProcess.layer),
            ),
          ),
          Effect.provideService(ProjectService.ProjectService, {
            getById: () => Effect.succeedNone,
          } as never),
          Effect.provide(ServerSettings.layerTest()),
        );
        yield* restore({ id: TICKET, projectId, worktreePath: folder, branch: BRANCH });
        assert.strictEqual(yield* branchOf(copy), BRANCH);
        assert.strictEqual(yield* run(copy, "rev-parse", "HEAD"), head);
        assert.strictEqual(
          yield* fileSystem.readLink(path.join(folder, "docs")),
          path.join(shop, "docs"),
        );
      }),
    ),
  );
});

/** Until the first turn of a chat is next. */
const untilStarting = Effect.fnUntraced(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService;
  const { runs } = yield* threads.getThreadProjection(threadId);
  if (runs[0]?.status !== "starting") {
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter(
        ({ event }) => event.type === "run.updated" && event.payload.status !== "preparing",
      ),
      Stream.take(1),
      Stream.runDrain,
    );
  }
  assert.strictEqual((yield* threads.getThreadProjection(threadId)).runs[0]?.status, "starting");
});

/**
 * The app's own stores, engine, launch and folders over real Git. Only the first turn never runs,
 * and a project's setup script is replaced by a look at the folder it would run in.
 */
const withApp = <A, E>(
  test: (made: {
    readonly shop: string;
    readonly api: string;
    readonly repositories: Effect.Success<typeof makeRepositories>;
    readonly setupSaw: Array<ReadonlyArray<string> | null>;
    /** Starts the ticket as the owner's click does, up to its first turn. */
    readonly start: Effect.Effect<OrchestrationV2ThreadShell, never, ThreadManagementService>;
    readonly engine: HarnessEngine["Service"];
    /** Puts back what is missing of a chat's folder, as its next turn does. */
    readonly nextTurn: (threadId: ThreadId) => Effect.Effect<void, Error>;
    /** Whether a chat's next turn would run the setup script before anything else. */
    readonly setupPending: (chat: OrchestrationV2ThreadShell) => Effect.Effect<boolean>;
    /** What happens in a main folder once a copy's checkout begins, before it looks for its branch. */
    readonly onCheckout: { run: (mainFolder: string) => Effect.Effect<void> };
  }) => Effect.Effect<
    A,
    E,
    | TicketCopies.TicketCopies
    | ThreadManagementService
    | OwnerNotices.OwnerNotices
    | HarnessGate.HarnessGate
    | ThreadLaunch.ThreadLaunchService
    | EventSink.EventSinkV2
  >,
) =>
  Effect.gen(function* () {
    const repositories = yield* makeRepositories;
    const { fileSystem, path, tmp, cloned } = repositories;
    const api = yield* cloned("shop/api");
    yield* cloned("shop/web");
    const shop = path.join(tmp, "shop");
    const setupSaw: Array<ReadonlyArray<string> | null> = [];
    const driver = HarnessSessionRule.CLAUDE_DRIVER;
    const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "resolver-ticket-again-",
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
        {
          instanceId: ProviderInstanceId.make(driver),
          driver,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: () => Effect.die("no turn runs here"),
        },
      ]),
    }).pipe(Layer.provide(HarnessSessionRule.layer));
    const layerGate = Layer.effect(HarnessGate.HarnessGate, makeOwnersGate(tmp)).pipe(
      Layer.provide(HarnessGate.memoryLedgerLayer),
    );
    const onCheckout: Parameters<typeof test>[0]["onCheckout"] = { run: () => Effect.void };
    // The rule asks the engine, which itself restores: bound once it runs, as in the app.
    const running = yield* Deferred.make<HarnessEngine["Service"]>();
    const layerGoneBranch = GoneBranch.layer.pipe(
      Layer.provide(
        Layer.succeed(HarnessEngine, {
          ticketFolder: (threadId: string) =>
            Effect.flatMap(Deferred.await(running), (engine) => engine.ticketFolder(threadId)),
        } as never),
      ),
    );
    const layerEngine = Layer.effect(HarnessEngine, EngineLive.make).pipe(
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, HOME)),
      Layer.provide(Layer.fresh(ThreadLaunch.layer)),
      // The test server's own one looks into another folder store, and its git can't tell what a
      // main folder has checked out.
      Layer.provideMerge(
        Layer.fresh(layerThreadWorktreeRestore).pipe(
          Layer.provide(
            Layer.effect(
              GitWorkflowService.GitWorkflowService,
              Effect.map(GitWorkflowService.GitWorkflowService, (git) =>
                GitWorkflowService.GitWorkflowService.of({
                  ...git,
                  pruneWorktrees: (input) =>
                    Effect.suspend(() => onCheckout.run(input.cwd)).pipe(
                      Effect.andThen(git.pruneWorktrees(input)),
                    ),
                }),
              ),
            ).pipe(Layer.provide(layerRealGit)),
          ),
          Layer.provide(layerGoneBranch),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ProviderSessionManagerV2, {} as never),
          Layer.succeed(ProjectFolders, {} as never),
          Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
            runForThread: ({ worktreePath }) =>
              fileSystem.readDirectory(worktreePath).pipe(
                Effect.orElseSucceed(() => null),
                Effect.map((entries) => {
                  setupSaw.push(entries);
                  return { status: "no-script" as const };
                }),
              ),
          }),
        ),
      ),
    );
    const layerApp = layerEngine.pipe(
      Layer.provideMerge(TicketCopies.layer),
      Layer.provideMerge(Layer.mergeAll(ProjectRepositories.layer, OwnerNotices.layer, layerGate)),
      Layer.provideMerge(layerBase),
    );
    return yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const engine = yield* HarnessEngine;
      yield* Deferred.succeed(running, engine);
      const threads = yield* ThreadManagementService;
      const worktrees = yield* ThreadWorktreeRestore;
      yield* projects.create({
        commandId: CommandId.make("project"),
        projectId,
        title: "Shop",
        workspaceRoot: shop,
      });
      const start = Effect.gen(function* () {
        const id = ThreadId.make(
          yield* engine.startTicketSession({
            code: "SHOP-1",
            title: "SHOP-1",
            folder: shop,
            unattended: false,
          }),
        );
        yield* untilStarting(id);
        return (yield* threads.getThreadShell(id))!;
      }).pipe(Effect.orDie);
      const nextTurn = (threadId: ThreadId) =>
        threads
          .getThreadProjection(threadId)
          .pipe(Effect.flatMap(({ thread }) => worktrees.restore(thread)));
      return yield* test({
        shop,
        api,
        repositories,
        setupSaw,
        start,
        engine,
        nextTurn,
        setupPending: (chat) =>
          worktrees.pendingSetup(chat).pipe(Effect.map((pending) => pending !== undefined)),
        onCheckout,
      });
    }).pipe(Effect.provide(layerApp));
  }).pipe(Effect.provide(layerTestGit), Effect.scoped);

/** Archives a chat as the app does, and tidies behind it with what the archive's event says. */
const archiveInApp = Effect.fnUntraced(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService;
  const { storedEvents } = yield* threads.dispatch({
    type: "thread.archive",
    commandId: CommandId.make(`archive:${threadId}`),
    threadId,
  });
  const archived = storedEvents.find(({ event }) => event.type === "thread.archived")!.event;
  assert(archived.type === "thread.archived");
  yield* TicketCopies.tidyArchived(archived.payload);
});

const unarchive = Effect.fnUntraced(function* (threadId: ThreadId) {
  yield* (yield* ThreadManagementService).dispatch({
    type: "thread.unarchive",
    commandId: CommandId.make(`unarchive:${threadId}`),
    threadId,
  });
});

/** Starts a sub-session of the ticket in its own copy of one repository, up to its first turn. */
const delegate = Effect.fnUntraced(function* (
  ticket: OrchestrationV2ThreadShell,
  repository: string,
) {
  const threads = yield* ThreadManagementService;
  const parent = (yield* threads.getThreadProjection(ticket.id)).runs[0]!;
  const commandId = CommandId.make("delegate");
  const { storedEvents } = yield* threads.dispatch({
    type: "delegated_task.request",
    createdBy: "agent",
    creationSource: "mcp",
    commandId,
    parentThreadId: ticket.id,
    parentRunId: parent.id,
    parentNodeId: parent.rootNodeId!,
    task: "Work on api",
    title: "Unit",
    modelSelection: ticket.modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: {
      type: "worktree",
      baseRef: ticket.branch!,
      branch: "unit/one",
      repositories: [{ path: repository }],
    },
    completionWake: "always",
  });
  const created = storedEvents.find(
    ({ event }) => event.type === "run.created" && event.threadId !== ticket.id,
  )!.event;
  assert(created.type === "run.created");
  const { threadId, payload } = created;
  yield* (yield* ThreadLaunch.ThreadLaunchService).prepareRun({
    commandId,
    threadId,
    runId: payload.id,
  });
  yield* untilStarting(threadId);
  return threadId;
});

/** Ends the sub-session's work, so it and its ticket may be archived. */
const finish = Effect.fnUntraced(function* (ticketId: ThreadId, unitId: ThreadId) {
  const threads = yield* ThreadManagementService;
  const now = yield* DateTime.now;
  const { runs, subagents } = yield* threads.getThreadProjection(ticketId);
  const finished = (yield* threads.getThreadProjection(unitId)).runs[0]!;
  const done = { status: "completed" as const, completedAt: now };
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make("unit:done"),
        type: "run.updated",
        threadId: unitId,
        runId: finished.id,
        occurredAt: now,
        payload: { ...finished, ...done },
      },
      {
        id: EventId.make("task:done"),
        type: "subagent.updated",
        threadId: ticketId,
        runId: runs[0]!.id,
        occurredAt: now,
        payload: { ...subagents[0]!, ...done, updatedAt: now },
      },
    ],
  });
});

it.live("a sub-session of a ticket that is in the archive already is tidied", () =>
  withApp(({ api, repositories, start }) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, commit } = repositories;
      const threads = yield* ThreadManagementService;
      const ticket = yield* start;
      const { path: copy } = yield* (yield* TicketCopies.TicketCopies).add({
        threadId: ticket.id,
        repository: "api",
      });
      const unitId = yield* delegate(ticket, api);
      const unit = (yield* threads.getThreadShell(unitId))!;
      const unitCopy = path.join(unit.worktreePath!, "api");
      yield* commit(unitCopy, "unit-work.txt");
      yield* run(copy, "merge", "--ff-only", "unit/one");
      yield* run(copy, "push", "origin", "HEAD:main");

      yield* finish(ticket.id, unitId);
      yield* archiveInApp(ticket.id);
      assert.isFalse(yield* fileSystem.exists(ticket.worktreePath!));
      yield* archiveInApp(unitId);
      assert.isFalse(yield* fileSystem.exists(unit.worktreePath!));
      assert.deepStrictEqual(yield* (yield* OwnerNotices.OwnerNotices).list(), []);
    }),
  ),
);

it.live("a ticket started again after its folder was tidied away works in it again", () =>
  withApp(({ api, repositories, setupSaw, setupPending, start, engine }) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, commit } = repositories;
      const copies = yield* TicketCopies.TicketCopies;
      const threads = yield* ThreadManagementService;
      const gate = yield* HarnessGate.HarnessGate;
      const first = yield* start;
      const folder = first.worktreePath!;
      const { path: copy } = yield* copies.add({ threadId: first.id, repository: "api" });
      const head = yield* commit(copy, "work.txt");
      yield* run(copy, "push", "origin", "HEAD:main");

      const archived = yield* threads.streamDomainEvents.pipe(
        Stream.filter((event) => event.type === "thread.archived"),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* threads.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive"),
        threadId: first.id,
      });
      const event = Option.getOrThrow(yield* Fiber.join(archived));
      assert(event.type === "thread.archived");
      yield* TicketCopies.tidyArchived(event.payload);
      assert.isFalse(yield* fileSystem.exists(folder));

      const again = yield* start;
      assert.notStrictEqual(again.id, first.id);
      assert.strictEqual(again.worktreePath, folder);
      assert.strictEqual(yield* run(copy, "symbolic-ref", "--short", "HEAD"), again.branch);
      assert.strictEqual(yield* run(copy, "rev-parse", "HEAD"), head);
      assert.deepStrictEqual(setupSaw.at(-1), ["api"]);
      // The launch ran the setup script in it, so the first turn does not run it a second time.
      assert.isFalse(yield* setupPending(again));

      yield* run(api, "remote", "set-url", "origin", "git@git.example:team/api.git");
      yield* gate.holdSettings(again.id, folder, yield* engine.ticketFolder(again.id));
      const verdict = yield* gate.preToolUse({
        threadId: again.id,
        cwd: folder,
        toolName: "Bash",
        toolInput: { command: `git -C ${path.join(folder, "api")} push origin ${again.branch}` },
        ask: () => Effect.succeed({ type: "deny" as const }),
      });
      assert.strictEqual(verdict?.behavior, "allow");
    }),
  ),
);

it.live("a chat is given the git data of the copies it has, as the main repositories tell it", () =>
  withApp(({ shop, api, repositories, start, engine }) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run } = repositories;
      const copies = yield* TicketCopies.TicketCopies;
      const ticket = yield* start;
      const gitData = engine
        .ticketFolder(ticket.id)
        .pipe(Effect.map((folder) => folder?.gitData ?? null));
      assert.deepStrictEqual(yield* gitData, []);

      // Another worktree has the plain name, so the copy's own folder is called otherwise.
      yield* run(api, "worktree", "add", "-b", "other", path.join(tmp, "elsewhere", "api"));
      const added = yield* copies.add({ threadId: ticket.id, repository: "api" });
      const common = path.join(api, ".git");
      const first = {
        common,
        worktree: path.join(common, "worktrees", "api1"),
        copy: yield* fileSystem.realPath(added.path),
      };
      assert.deepStrictEqual(yield* gitData, [first]);
      assert.strictEqual(yield* run(added.path, "rev-parse", "--absolute-git-dir"), first.worktree);
      const second = yield* copies.add({ threadId: ticket.id, repository: "web" });
      const web = path.join(shop, "web", ".git");
      const both = [
        first,
        {
          common: web,
          worktree: path.join(web, "worktrees", "web"),
          copy: yield* fileSystem.realPath(second.path),
        },
      ];
      assert.deepStrictEqual(yield* gitData, both);

      // The agent writes in its copy: what stands there opens no other folder.
      yield* fileSystem.writeFileString(path.join(added.path, ".git"), `gitdir: ${tmp}\n`);
      assert.deepStrictEqual(yield* gitData, both);
    }),
  ),
);

describe("a copy whose branch was deleted while its chat was in the archive", () => {
  type App = Parameters<Parameters<typeof withApp>[0]>[0];

  /** The branch in a main folder; empty when there is none. */
  const branchIn = ({ shop, repositories }: App, repository: string, branch: string) =>
    repositories.run(
      repositories.path.join(shop, repository),
      "branch",
      "--list",
      "--format=%(refname:short)",
      branch,
    );

  /**
   * A ticket with copies of `api` and `web`, their work on the main branch, archived and tidied.
   * By then the main folder of `api` stands on another ticket's branch, with a commit of its own.
   */
  const archivedTicket = Effect.fnUntraced(function* (
    app: App,
    deleted: ReadonlyArray<"api" | "web">,
  ) {
    const { fileSystem, path, run, commit } = app.repositories;
    const copies = yield* TicketCopies.TicketCopies;
    const ticket = yield* app.start;
    const folder = ticket.worktreePath!;
    const branch = ticket.branch!;
    for (const repository of ["api", "web"]) {
      const { path: copy } = yield* copies.add({ threadId: ticket.id, repository });
      yield* commit(copy, "work.txt");
      yield* run(copy, "push", "origin", "HEAD:main");
    }
    yield* archiveInApp(ticket.id);
    assert.isFalse(yield* fileSystem.exists(folder));
    yield* run(app.api, "switch", "-c", "feature/other");
    const other = yield* commit(app.api, "other-ticket.txt");
    for (const repository of deleted) {
      yield* run(path.join(app.shop, repository), "branch", "-D", branch);
    }
    const names = (threadId: ThreadId) =>
      copies
        .list(threadId)
        .pipe(Effect.map((list) => list?.map(({ repository }) => repository.name)));
    /** The main folder of `api` is as the other ticket left it. */
    const mainUntouched = Effect.gen(function* () {
      assert.strictEqual(yield* run(app.api, "symbolic-ref", "--short", "HEAD"), "feature/other");
      assert.strictEqual(yield* run(app.api, "rev-parse", "HEAD"), other);
      assert.strictEqual(yield* run(app.api, "status", "--porcelain"), "");
    });
    return { ticket, folder, branch, copies, names, mainUntouched };
  });

  it.live(
    "a ticket started again comes back without it, and takes it in from the main branch",
    () =>
      withApp((app) =>
        Effect.gen(function* () {
          const { fileSystem, path, tmp, run, publish } = app.repositories;
          const { folder, branch, copies, names, mainUntouched } = yield* archivedTicket(app, [
            "api",
          ]);
          yield* run(path.join(tmp, "publishers", "api"), "pull", "--ff-only", "origin", "main");
          const newest = yield* publish("shop/api", "newer.txt");

          const again = yield* app.start;
          assert.strictEqual(again.worktreePath, folder);
          const [copy, web] = [path.join(folder, "api"), path.join(folder, "web")];
          assert.isFalse(yield* fileSystem.exists(copy));
          assert.strictEqual(yield* branchIn(app, "api", branch), "");
          assert.strictEqual(yield* run(web, "symbolic-ref", "--short", "HEAD"), branch);
          assert.isTrue(yield* fileSystem.exists(path.join(web, "work.txt")));
          assert.deepStrictEqual(yield* names(again.id), ["web"]);
          yield* mainUntouched;

          yield* copies.add({ threadId: again.id, repository: "api" });
          assert.strictEqual(yield* run(copy, "rev-parse", "HEAD"), newest);
          assert.strictEqual(yield* run(copy, "symbolic-ref", "--short", "HEAD"), branch);
          assert.deepStrictEqual(yield* names(again.id), ["web", "api"]);
          yield* mainUntouched;
        }),
      ),
  );

  it.live("the same chat out of the archive too, and a branch only on the remote comes back", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const { fileSystem, path, run } = app.repositories;
        const { ticket, folder, branch, names } = yield* archivedTicket(app, ["api"]);
        const main = path.join(app.shop, "web");
        const work = yield* run(main, "rev-parse", branch);
        yield* run(main, "push", "origin", branch);
        yield* run(main, "branch", "-D", branch);

        yield* unarchive(ticket.id);
        yield* app.nextTurn(ticket.id);
        assert.isFalse(yield* fileSystem.exists(path.join(folder, "api")));
        assert.strictEqual(yield* branchIn(app, "api", branch), "");
        assert.strictEqual(yield* run(path.join(folder, "web"), "rev-parse", "HEAD"), work);
        assert.strictEqual(yield* branchIn(app, "web", branch), branch);
        assert.deepStrictEqual(yield* names(ticket.id), ["web"]);
      }),
    ),
  );

  it.live("with every branch gone and GitHub out of reach the ticket still starts", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const { fileSystem, originOf } = app.repositories;
        const { folder, copies, names } = yield* archivedTicket(app, ["api", "web"]);
        for (const repository of ["shop/api", "shop/web"]) {
          yield* fileSystem.remove(originOf(repository), { recursive: true });
        }
        const again = yield* app.start;
        assert.strictEqual(again.worktreePath, folder);
        assert.deepStrictEqual(yield* fileSystem.readDirectory(folder), []);
        assert.deepStrictEqual(yield* names(again.id), []);
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: again.id, repository: "api" })),
          "api could not be fetched from GitHub, so no copy was made. Try again when it can be reached.",
        );
      }),
    ),
  );

  it.live("what a removal left of it makes room for the new copy, an own file does not", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const { fileSystem, path, run } = app.repositories;
        const { folder, branch, copies } = yield* archivedTicket(app, ["api", "web"]);
        const [api, web] = [path.join(folder, "api"), path.join(folder, "web")];
        for (const copy of [api, web]) {
          yield* fileSystem.makeDirectory(path.join(copy, "node_modules", "left"), {
            recursive: true,
          });
        }
        yield* fileSystem.writeFileString(path.join(web, "notes.txt"), "mine\n");

        const { id: threadId } = yield* app.start;
        yield* copies.add({ threadId, repository: "api" });
        assert.strictEqual(yield* run(api, "symbolic-ref", "--short", "HEAD"), branch);
        assert.isFalse(yield* fileSystem.exists(path.join(api, "node_modules")));

        assert.include(
          yield* refusal(copies.add({ threadId, repository: "web" })),
          `${web} already holds files, so no worktree can go there.`,
        );
        assert.deepStrictEqual((yield* fileSystem.readDirectory(web)).toSorted(), [
          "node_modules",
          "notes.txt",
        ]);
      }),
    ),
  );

  it.live("a branch deleted while the ticket comes back is not made anew either", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const { fileSystem, path, run } = app.repositories;
        const { ticket, folder, branch, names, mainUntouched } = yield* archivedTicket(app, []);
        yield* unarchive(ticket.id);
        app.onCheckout.run = (mainFolder) =>
          mainFolder === app.api
            ? run(app.api, "branch", "-D", branch).pipe(Effect.orDie, Effect.asVoid)
            : Effect.void;
        yield* app.nextTurn(ticket.id).pipe(Effect.ignore);
        assert.isFalse(yield* fileSystem.exists(path.join(folder, "api")));
        assert.strictEqual(yield* branchIn(app, "api", branch), "");
        yield* mainUntouched;

        yield* app.nextTurn(ticket.id);
        assert.deepStrictEqual(yield* names(ticket.id), ["web"]);
      }),
    ),
  );

  it.live("a sub-session is refused, and nothing is made", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const { fileSystem, run, commit } = app.repositories;
        const threads = yield* ThreadManagementService;
        const ticket = yield* app.start;
        yield* (yield* TicketCopies.TicketCopies).add({ threadId: ticket.id, repository: "api" });
        const unitId = yield* delegate(ticket, app.api);
        const unit = (yield* threads.getThreadShell(unitId))!;
        yield* finish(ticket.id, unitId);
        yield* archiveInApp(unitId);
        assert.isFalse(yield* fileSystem.exists(unit.worktreePath!));
        yield* run(app.api, "switch", "-c", "feature/other");
        yield* commit(app.api, "other-ticket.txt");
        yield* run(app.api, "branch", "-D", "unit/one");

        yield* unarchive(unitId);
        assert.strictEqual(
          yield* refusal(app.nextTurn(unitId)),
          "The branch unit/one of api is gone, so this session's copy can't come back. Start a new session.",
        );
        assert.isFalse(yield* fileSystem.exists(unit.worktreePath!));
        assert.strictEqual(yield* branchIn(app, "api", "unit/one"), "");
      }),
    ),
  );
});
