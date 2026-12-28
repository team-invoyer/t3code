import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import * as ProjectRepositories from "./ProjectRepositories.ts";
import { layerTestGit, makeRepositories } from "./repositories.testkit.ts";

const projectId = ProjectId.make("project-1");

const withShop = <A, E>(
  test: (
    context: Effect.Success<typeof makeRepositories> & {
      readonly shop: string;
      readonly repositories: ProjectRepositories.ProjectRepositories["Service"];
      readonly store: TaskFolderStore.TaskFolderStore["Service"];
    },
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const made = yield* makeRepositories;
    const shop = made.path.join(made.tmp, "shop");
    yield* made.fileSystem.makeDirectory(shop);
    const layer = ProjectRepositories.layer.pipe(
      Layer.provideMerge(TaskFolderStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
      Layer.provide(
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          get: (id: ProjectId) =>
            Effect.succeed(
              id === projectId
                ? Option.some({ projectId, workspaceRoot: shop, trackedFolders: [] })
                : Option.none(),
            ),
        } as never),
      ),
    );
    return yield* Effect.gen(function* () {
      return yield* test({
        ...made,
        shop,
        repositories: yield* ProjectRepositories.ProjectRepositories,
        store: yield* TaskFolderStore.TaskFolderStore,
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(layerTestGit), Effect.scoped);

const refusal = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("ProjectRepositories", () => {
  it.live("a plain folder with two repositories has several", () =>
    withShop(({ path, shop, local, repositories }) =>
      Effect.gen(function* () {
        assert.isFalse(yield* repositories.several(projectId));
        const web = yield* local("shop/web");
        const api = yield* local("shop/packages/api");
        assert.isTrue(yield* repositories.several(projectId));
        // Named by where they are, so `<project>/<name>` is always the main folder.
        assert.deepStrictEqual(yield* repositories.list(projectId), [
          { name: path.join("packages", "api"), folder: api },
          { name: "web", folder: web },
        ]);
        assert.strictEqual(path.join(shop, "web"), web);
      }),
    ),
  );

  it.live("a repository that contains another has one", () =>
    withShop(({ local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop");
        yield* local("shop/plugin");
        assert.isFalse(yield* repositories.several(projectId));
      }),
    ),
  );

  it.live("git worktrees beside the repositories are not listed", () =>
    withShop(({ path, shop, local, run, repositories }) =>
      Effect.gen(function* () {
        const api = yield* local("shop/api");
        yield* run(api, "worktree", "add", "-b", "T-1", path.join(shop, "api-1"));
        assert.deepStrictEqual(
          (yield* repositories.list(projectId)).map(({ name }) => name),
          ["api"],
        );
      }),
    ),
  );

  it.live("a path in a ticket folder resolves to its repository", () =>
    withShop(({ path, tmp, shop, local, repositories, store }) =>
      Effect.gen(function* () {
        const api = yield* local("shop/api");
        const found = { name: "api", folder: api };
        const root = path.join(tmp, "worktrees", "shop", "T-1");
        const ticketFolder: TaskFolder = {
          root,
          projectId,
          projectRoot: shop,
          anchor: shop,
          projectPath: root,
          projectIsWorktree: false,
          repositories: [],
        };
        yield* store.put(ticketFolder);
        for (const named of [
          "api",
          "./api/",
          api,
          path.join(root, "api"),
          path.join(root, "api", "src"),
        ]) {
          assert.deepStrictEqual(yield* repositories.resolve(projectId, named), found);
        }
        // Another project's ticket folder is no way into this one's repositories.
        const foreign = path.join(tmp, "worktrees", "other", "T-2");
        yield* store.put({
          ...ticketFolder,
          projectId: ProjectId.make("project-2"),
          root: foreign,
          projectPath: foreign,
        });
        assert.include(
          yield* refusal(repositories.resolve(projectId, path.join(foreign, "api"))),
          "is not a repository of this project.",
        );
      }),
    ),
  );

  it.live("an unknown name lists what there is", () =>
    withShop(({ shop, local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop/api");
        yield* local("shop/web");
        const elsewhere = yield* local("other/api");
        for (const named of ["wbe", shop, elsewhere, "../other/api", "api/../../other/api"]) {
          assert.strictEqual(
            yield* refusal(repositories.resolve(projectId, named)),
            `"${named}" is not a repository of this project. It has: api, web.`,
          );
        }
      }),
    ),
  );

  it.live(
    "the start is the remote's newest main commit while the main folder stands on a ticket branch",
    () =>
      withShop(({ cloned, publish, run, commit, repositories }) =>
        Effect.gen(function* () {
          const folder = yield* cloned("shop/api");
          yield* run(folder, "switch", "-c", "feature/T-9");
          yield* commit(folder, "other-ticket.txt");
          const newest = yield* publish("shop/api", "newer.txt");
          const before = yield* run(folder, "status", "--porcelain", "--branch");
          assert.deepStrictEqual(yield* repositories.start({ name: "api", folder }), {
            commit: newest,
            base: "origin/main",
          });
          assert.strictEqual(yield* run(folder, "status", "--porcelain", "--branch"), before);
        }),
      ),
  );

  it.live("a local main branch with unpushed commits is not the start", () =>
    withShop(({ cloned, run, commit, repositories }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api", "master");
        const pushed = yield* run(folder, "rev-parse", "origin/master");
        yield* commit(folder, "unpushed.txt");
        assert.deepStrictEqual(yield* repositories.start({ name: "api", folder }), {
          commit: pushed,
          base: "origin/master",
        });
      }),
    ),
  );

  it.live("the main branch is asked once when it is unknown", () =>
    withShop(({ cloned, tmp, run, repositories, originOf }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api", "trunk");
        yield* run(folder, "remote", "set-head", "origin", "--delete");
        assert.strictEqual(
          (yield* repositories.start({ name: "api", folder })).base,
          "origin/trunk",
        );
        assert.strictEqual(
          yield* run(folder, "symbolic-ref", "refs/remotes/origin/HEAD"),
          "refs/remotes/origin/trunk",
        );

        // A remote whose HEAD names no branch does not say it, and nothing is guessed.
        yield* run(folder, "remote", "set-head", "origin", "--delete");
        const origin = `--git-dir=${originOf("shop/api")}`;
        yield* run(tmp, origin, "symbolic-ref", "HEAD", "refs/heads/nowhere");
        assert.strictEqual(
          yield* refusal(repositories.start({ name: "api", folder })),
          "GitHub does not say which branch of api is the main one, so no copy was made.",
        );
      }),
    ),
  );

  it.live("without a remote local main or master is the start", () =>
    withShop(({ local, run, commit, repositories }) =>
      Effect.gen(function* () {
        const master = yield* local("shop/old", "master");
        const oldest = yield* run(master, "rev-parse", "HEAD");
        yield* run(master, "switch", "-c", "T-9");
        yield* commit(master, "other-ticket.txt");
        assert.deepStrictEqual(yield* repositories.start({ name: "old", folder: master }), {
          commit: oldest,
          base: "master",
        });
        yield* run(master, "branch", "main", "T-9");
        assert.strictEqual(
          (yield* repositories.start({ name: "old", folder: master })).base,
          "main",
        );

        const neither = yield* local("shop/odd", "develop");
        assert.strictEqual(
          yield* refusal(repositories.start({ name: "odd", folder: neither })),
          "GitHub does not say which branch of odd is the main one, so no copy was made.",
        );
      }),
    ),
  );

  it.live("a branch is looked for on the remote as it is now", () =>
    withShop(({ tmp, cloned, local, publish, run, repositories, originOf }) =>
      Effect.gen(function* () {
        const api = { name: "api", folder: yield* cloned("shop/api") };
        const branch = "feature/T-1";
        assert.isNull(yield* repositories.remoteBranch(api, branch));
        const pushed = yield* publish("shop/api", "from-elsewhere.txt", branch);
        assert.strictEqual(yield* repositories.remoteBranch(api, branch), pushed);
        // One the remote has no more leaves its old mark in the clone, which does not count.
        yield* run(
          tmp,
          `--git-dir=${originOf("shop/api")}`,
          "update-ref",
          "-d",
          `refs/heads/${branch}`,
        );
        assert.isNull(yield* repositories.remoteBranch(api, branch));
        const tool = { name: "tool", folder: yield* local("shop/tool") };
        assert.isNull(yield* repositories.remoteBranch(tool, branch));
      }),
    ),
  );

  it.live("an unreachable remote is refused", () =>
    withShop(({ cloned, fileSystem, repositories, originOf }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api");
        yield* fileSystem.remove(originOf("shop/api"), { recursive: true });
        for (const asked of [
          repositories.start({ name: "api", folder }).pipe(Effect.asVoid),
          repositories.remoteBranch({ name: "api", folder }, "feature/T-1").pipe(Effect.asVoid),
        ]) {
          assert.strictEqual(
            yield* refusal(asked),
            "api could not be fetched from GitHub, so no copy was made. Try again when it can be reached.",
          );
        }
      }),
    ),
  );
});
