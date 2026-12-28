import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "../../workspace/TaskFolders.testkit.ts";
import * as ProjectRepositories from "../projects/ProjectRepositories.ts";
import { layerTestGit, makeRepositories } from "../projects/repositories.testkit.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import * as TicketCopies from "./TicketCopies.ts";

const TICKET = ThreadId.make("thread:ticket");
const BRANCH = "feature/T-1";

interface Chat {
  worktreePath: string | null;
  branch: string | null;
  archived?: boolean;
  parent?: ThreadId;
}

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
  const threads = Layer.succeed(ThreadManagementService, {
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
          lineage: { parentThreadId: chat.parent ?? null },
          issues: [
            invoyerIssueLink({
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
    Layer.provide(threads),
    Layer.provideMerge(ProcessRunner.layer),
    Layer.provide(
      Layer.succeed(TicketCopies.CopyTrust, (_threadId, copy) =>
        Effect.sync(() => void trusted.push(copy)),
      ),
    ),
  );
  /** Gives `id` a new folder, as the engine starts a ticket. */
  const openFolder = Effect.fnUntraced(function* (id: ThreadId, branch = BRANCH) {
    const taskFolders = yield* TaskFolders.TaskFolders;
    const plan = yield* taskFolders.plan({ projectId, repositories: [] });
    const { taskFolder } = yield* taskFolders.create({
      plan: plan!,
      branch,
      projectStart: { refName: "HEAD", baseRefName: "HEAD" },
      startFromOrigin: false,
      projectCommands: "permitted",
    });
    chats.set(id, { worktreePath: taskFolder.projectPath, branch });
    // What T3 itself knows of the chat; the tests' folders all belong to this one.
    state.thread = { worktreePath: taskFolder.projectPath, branch };
    return taskFolder.projectPath;
  });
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
    layer,
    openFolder,
    mainState,
    branchOf,
    commit,
  };
});

const withTicket = <A, E>(
  test: (
    made: Effect.Success<typeof makeTicket> & {
      readonly copies: TicketCopies.TicketCopies["Service"];
      readonly folder: string;
    },
  ) => Effect.Effect<A, E, TaskFolders.TaskFolders>,
) =>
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

  it.live("a branch that is open elsewhere is refused with the folder it is open in", () =>
    withTicket(({ api, run, copies }) =>
      Effect.gen(function* () {
        yield* run(api, "switch", "-c", BRANCH);
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: TICKET, repository: "api" })),
          `The branch ${BRANCH} of api is open in ${api}. Finish or remove that copy first, or pass another branch_name.`,
        );
        const other = { threadId: TICKET, repository: "api", branchName: "feature/T-1-again" };
        assert.strictEqual((yield* copies.add(other)).branch, "feature/T-1-again");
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

  it.live("two adds at once make two copies on one branch", () =>
    withTicket(({ path, folder, copies, branchOf }) =>
      Effect.gen(function* () {
        const results = yield* Effect.all(
          [
            copies.add({ threadId: TICKET, repository: "api", branchName: "fix/a" }),
            copies.add({ threadId: TICKET, repository: "web" }),
          ],
          { concurrency: "unbounded" },
        );
        const branches = yield* Effect.forEach(["api", "web"], (name) =>
          branchOf(path.join(folder, name)),
        );
        assert.deepStrictEqual(
          results.map(({ branch }) => branch),
          branches,
        );
        assert.strictEqual((yield* copies.list(TICKET))?.length, 2);
        assert.lengthOf(new Set(branches), 1);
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

  it.live("a chat that has no ticket folder is told why it can't", () =>
    withTicket(({ api, copies, chats, state }) =>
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
        state.workspaceRoot = api;
        assert.strictEqual(
          yield* refusal(copies.add({ threadId: root, repository: "api" })),
          "This project has one repository, and this chat works in it. There is nothing to take in.",
        );
      }),
    ),
  );
});
